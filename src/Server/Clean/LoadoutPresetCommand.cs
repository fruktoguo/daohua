using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Protocol;

namespace Server.Clean;

/// <summary>处理角色自己的命名配装；不会修改实际穿戴。</summary>
public static class LoadoutPresetCommand
{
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
        // 改名不重新校验装配，允许已失去部分装备的预设仍能改名。
        var config = request.Config is null && index >= 0 ? presets[index].Config
            : PlayerLoadoutPresets.ValidateForSave(player, request.Config ?? PlayerLoadoutPresets.Capture(player, data), data, wallet.Get);
        var preset = new PlayerLoadoutPreset(request.Id ?? request.CreateId ?? Guid.NewGuid(), name, config);
        if (index >= 0) presets[index] = preset;
        else presets.Add(preset);
        player.Touch(PlayerSectionKind.Loadout);
    }

    private sealed record SaveRequest(Guid? Id, Guid? CreateId, string? Name, PlayerLoadoutPresetConfig? Config);
}

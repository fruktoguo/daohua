using System.Globalization;
using Domain.GameData;
using Domain.Simulation;
using Protocol;

namespace Server.Clean;

/// <summary>
/// 领域模拟事件到战报日志传输 DTO 的映射器。
/// 核心契约：
/// 1. 采用结构化标记模板语法：`{{kind:id|label|extra}}`（如 `{{action:id|名称}}`，`{{item:id|道具名|数量}}`）；
/// 2. 服务端只产出语义标记模板，前端统一负责按类型高亮着色、道具悬浮卡片展示和数量格式化；
/// 3. 所有产出物名称根据游戏配表（GameDataCatalog）即时解析，保持数据源唯一。
/// </summary>
public static class SimulationLogMapper
{
    /// <summary>
    /// 将确定性推进产生的领域模拟事件集合转换为带单调递增 Sequence 的战报日志 DTO，并写入环形缓冲区。
    /// 当事件数量超过 bufferCapacity (默认 200) 时，按频道各自仅格式化并保留最新的 bufferCapacity 条有效日志，
    /// 既消除超量事件的 GC 尖峰，又避免离线/多波次高频战斗与自动消耗品事件截断系统频道日志。
    /// </summary>
    public static IReadOnlyList<LogEventDto> ToLogEvents(IReadOnlyList<SimulationEvent> events, GameDataCatalog gameData, PlayerLogBuffer buffer,
        int bufferCapacity = PlayerLogBuffer.DefaultChannelCapacity)
    {
        if (events.Count == 0) return [];
        var result = new List<LogEventDto>();
        if (events.Count <= bufferCapacity)
        {
            for (var i = 0; i < events.Count; i++)
            {
                AppendFormattedEvent(events[i], gameData, buffer, result);
            }
        }
        else
        {
            var kept = new List<(string Channel, string Template, long TimestampUnixMs, int Count)>(
                Math.Min(events.Count, Math.Max(1, bufferCapacity) * 2));
            var systemKept = 0;
            var combatKept = 0;
            var systemFull = false;
            var combatFull = false;
            string? lastKeptChannel = null;
            string? lastKeptTemplate = null;
            for (var i = events.Count - 1; i >= 0; i--)
            {
                var channel = LogChannels.FromEventCode(events[i].Code);
                if (channel is null) continue;
                var isCombat = string.Equals(channel, LogChannels.Combat, StringComparison.Ordinal);
                if (isCombat ? combatFull : systemFull)
                {
                    // 已满频道被跳过时，原时间线中该事件仍阻断前后异频道/异条目的连续性，必须重置折叠锚点防跨事件误合并。
                    lastKeptChannel = null;
                    lastKeptTemplate = null;
                    continue;
                }

                var template = ToTemplate(events[i], gameData);
                var timestamp = events[i].At.ToUnixTimeMilliseconds();
                var foldsIntoNext = string.Equals(channel, lastKeptChannel, StringComparison.Ordinal)
                    && string.Equals(template, lastKeptTemplate, StringComparison.Ordinal);
                if (foldsIntoNext)
                {
                    var lastIndex = kept.Count - 1;
                    var prev = kept[lastIndex];
                    kept[lastIndex] = (prev.Channel, prev.Template, Math.Max(prev.TimestampUnixMs, timestamp), prev.Count + 1);
                    continue;
                }
                if (isCombat)
                {
                    if (combatKept >= bufferCapacity)
                    {
                        combatFull = true;
                        if (systemFull) break;
                        lastKeptChannel = null;
                        lastKeptTemplate = null;
                        continue;
                    }
                    combatKept++;
                }
                else
                {
                    if (systemKept >= bufferCapacity)
                    {
                        systemFull = true;
                        if (combatFull) break;
                        lastKeptChannel = null;
                        lastKeptTemplate = null;
                        continue;
                    }
                    systemKept++;
                }
                kept.Add((channel, template, timestamp, 1));
                lastKeptChannel = channel;
                lastKeptTemplate = template;
            }
            for (var i = kept.Count - 1; i >= 0; i--)
            {
                var (channel, template, timestamp, count) = kept[i];
                AppendPreformattedEvent(channel, template, timestamp, buffer, result, count);
            }
        }

        for (var i = 0; i < result.Count; i++)
        {
            buffer.Append(result[i]);
        }

        return result;
    }

    private static void AppendFormattedEvent(SimulationEvent simulationEvent, GameDataCatalog gameData, PlayerLogBuffer buffer, List<LogEventDto> result)
    {
        var channel = LogChannels.FromEventCode(simulationEvent.Code);
        if (channel is null) return;

        var template = ToTemplate(simulationEvent, gameData);
        var timestamp = simulationEvent.At.ToUnixTimeMilliseconds();
        AppendPreformattedEvent(channel, template, timestamp, buffer, result);
    }

    private static void AppendPreformattedEvent(string channel, string template, long timestamp,
        PlayerLogBuffer buffer, List<LogEventDto> result, int count = 1)
    {
        var sequence = buffer.NextSequenceRange(count);

        if (result.Count > 0 && result[^1].Template == template && result[^1].Channel == channel
            && result[^1].Sequence + count == sequence)
        {
            var last = result[^1];
            result[^1] = last with
            {
                Sequence = sequence,
                TimestampUnixMilliseconds = Math.Max(last.TimestampUnixMilliseconds, timestamp),
                Count = last.Count + count
            };
        }
        else
        {
            var logEvent = new LogEventDto(
                sequence,
                timestamp,
                template,
                count,
                channel,
                buffer.StreamId);
            result.Add(logEvent);
        }
    }

    private static string ToTemplate(SimulationEvent simulationEvent, GameDataCatalog gameData) => simulationEvent.Code switch
    {
        "action.completed" => BuildActionCompleted(simulationEvent, gameData),
        // 新手引导赠送/终奖：Message 为不带句号的主句，结构化物品明细按同一引用语法拼接。
        "tutorial.grant" or "tutorial.completed" => BuildTutorial(simulationEvent, gameData),
        _ => simulationEvent.Message
    };

    private static string BuildActionCompleted(SimulationEvent simulationEvent, GameDataCatalog gameData)
    {
        var builder = new StringBuilder("完成行动 {{action:")
            .Append(simulationEvent.ActionId?.Value ?? string.Empty)
            .Append('|')
            .Append(simulationEvent.Message)
            .Append("}}");
        if (simulationEvent.ItemDeltas is not { Count: > 0 } deltas) return builder.ToString();
        builder.Append("，获得 ");
        AppendItemList(builder, deltas, gameData);
        return builder.ToString();
    }

    /// <summary>新手引导事件：主句 + 物品明细（与行动完成同一引用语法）。</summary>
    private static string BuildTutorial(SimulationEvent simulationEvent, GameDataCatalog gameData)
    {
        if (simulationEvent.ItemDeltas is not { Count: > 0 } deltas) return simulationEvent.Message;
        var builder = new StringBuilder(simulationEvent.Message).Append('：');
        AppendItemList(builder, deltas, gameData);
        return builder.ToString();
    }

    /// <summary>按 ItemId 排序追加 {{item:id|名称|数量}} 引用列表，保证同一模拟产出同一条文本。</summary>
    private static void AppendItemList(StringBuilder builder, IReadOnlyDictionary<ItemId, double> deltas, GameDataCatalog gameData)
    {
        var items = new KeyValuePair<ItemId, double>[deltas.Count];
        var idx = 0;
        foreach (var kv in deltas) items[idx++] = kv;
        if (items.Length > 1)
        {
            // 字典枚举顺序不稳定：按 ItemId 排序保证同一模拟产出同一条战报文本。
            Array.Sort(items, static (a, b) => string.CompareOrdinal(a.Key.Value, b.Key.Value));
        }

        var first = true;
        for (var i = 0; i < items.Length; i++)
        {
            var pair = items[i];
            if (!first) builder.Append('、');
            builder.Append("{{item:")
                .Append(pair.Key.Value)
                .Append('|')
                .Append(ItemName(gameData, pair.Key))
                .Append('|')
                .AppendFormat(CultureInfo.InvariantCulture, "{0:0.######}", pair.Value)
                .Append("}}");
            first = false;
        }
    }

    /// <summary>
    /// 资产名称解析：物品与装备共用同一引用语法，装备产出（锻造/强化链）同样必须显示中文名，
    /// 否则日志会裸显 `equipment.*` 标识。
    /// </summary>
    private static string ItemName(GameDataCatalog gameData, ItemId itemId) =>
        ReadName(gameData.RawItems, itemId.Value)
        ?? ReadName(gameData.RawEquipments, itemId.Value)
        ?? itemId.Value;

    private static string? ReadName(IReadOnlyDictionary<string, JsonElement> table, string id)
    {
        if (!table.TryGetValue(id, out var row)) return null;
        return row.TryGetProperty("name", out var name) && name.ValueKind == JsonValueKind.String
            ? name.GetString()
            : null;
    }
}
